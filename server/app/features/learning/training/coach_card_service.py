"""Coach-callable and Review-Queue card creation & activation service.

Single backend entry point shared by Coach tools (`manage_learning_task`),
Review Queue `accept` materialization, and direct flashcard creation commands.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, cast
from uuid import uuid4

from ....core.models import (
    CardGenerationContext,
    ResponseLanguage,
    TrainingCardCandidateSnapshot,
    TrainingCardCreatedFrom,
    utc_now,
)
from ....core.subject_taxonomy import classify_learning_subject
from ....platform.text import localized_text as _localized_text
from ..memory.proactive_review_concepts import normalize_review_concept_key
from .card_generator import CardGenerationService
from .card_templates import _ensure_flash_contract
from .coach_card_coercion import (
    activate_saved_card,
    card_response_payload,
    clean_fill_blanks,
    clean_int_list,
    clean_string_list,
    coerce_option_index,
    coerce_option_indices,
    initialize_card_fsrs_state,
    normalize_answer_mode,
    resolve_workspace_card_language,
    synthesize_expected_answer,
    validate_flash_answer_key,
)
from .coach_card_coercion import normalize_card_type as normalize_card_type
from .guided_packs import _ensure_practice_contract

logger = logging.getLogger(__name__)

_SUPPORTED_LANGS = frozenset({
    "zh-CN", "en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR",
})


def _typed_lang(lang: str) -> ResponseLanguage | None:
    return cast(ResponseLanguage, lang) if lang in _SUPPORTED_LANGS else None


def create_and_activate_review_card(
    memory_service: Any,
    workspace_id: str,
    *,
    title: str = "",
    question: str = "",
    focus_area: str = "",
    target_skill: str = "",
    answer_mode: str = "text",
    options: list[str] | None = None,
    correct_option_index: int | str | None = None,
    correct_option_indices: list[int | str] | None = None,
    fill_blank_answers: dict[str, str] | list[str] | None = None,
    correct_sort_order: list[int] | None = None,
    expected_answer: str = "",
    hint_ladder: list[str] | None = None,
    common_mistakes: list[str] | None = None,
    feedback: dict[str, str] | None = None,
    context: str = "",
    why_now: str = "",
    difficulty: str = "medium",
    created_from: TrainingCardCreatedFrom = "review_due",
    due_at: datetime | str | None = None,
    response_language: str | None = None,
    card_generator: CardGenerationService | None = None,
    activate: bool = True,
) -> dict[str, Any]:
    """Create, persist, FSRS-register, and activate one interactive Review Card (`flash`)."""
    lang = resolve_workspace_card_language(memory_service, workspace_id, response_language)
    cleaned_options = clean_string_list(options)
    cleaned_blanks = clean_fill_blanks(fill_blank_answers)
    cleaned_sort = clean_int_list(correct_sort_order)
    raw_mode_key = str(answer_mode or "").strip().lower().replace("-", "_").replace(" ", "_")
    if raw_mode_key in {"true_false", "boolean", "tf", "judge"} and not cleaned_options:
        cleaned_options = [_localized_text("True", "正确", lang), _localized_text("False", "错误", lang)]
    coerced_indices = coerce_option_indices(correct_option_indices, cleaned_options)
    coerced_index = coerce_option_index(correct_option_index, cleaned_options)
    if coerced_index is None and coerced_indices:
        coerced_index = coerced_indices[0]
    if coerced_index is not None and coerced_index not in coerced_indices:
        coerced_indices = sorted([*coerced_indices, coerced_index])
    resolved_mode = normalize_answer_mode(
        answer_mode,
        options=cleaned_options,
        fill_blank_answers=cleaned_blanks,
        correct_sort_order=cleaned_sort,
        correct_option_indices=coerced_indices,
    )
    if resolved_mode == "true_false" and not cleaned_options:
        cleaned_options = [_localized_text("True", "正确", lang), _localized_text("False", "错误", lang)]
        if coerced_index is None and expected_answer.strip():
            lowered = expected_answer.strip().lower()
            if lowered in {"true", "yes", "1", "正确", "对", "是"}:
                coerced_index, coerced_indices = 0, [0]
            elif lowered in {"false", "no", "0", "错误", "错", "否"}:
                coerced_index, coerced_indices = 1, [1]

    cleaned_focus = str(focus_area or target_skill or title).strip()
    cleaned_skill = str(target_skill or cleaned_focus).strip()
    cleaned_question = str(question or "").strip()
    resolved_expected = synthesize_expected_answer(
        answer_mode=resolved_mode,
        expected_answer=expected_answer,
        options=cleaned_options,
        correct_option_index=coerced_index,
        correct_option_indices=coerced_indices,
        fill_blank_answers=cleaned_blanks,
        correct_sort_order=cleaned_sort,
    )
    gen_ctx = CardGenerationContext(
        workspace_id=workspace_id,
        source="review_due" if created_from == "review_due" else "conversation_gap",
        card_type="flash",
        focus_area=cleaned_focus,
        target_skill=cleaned_skill,
        context_hint=str(context or "").strip(),
        why_now=str(why_now or "").strip(),
        difficulty=difficulty if difficulty in {"easy", "medium", "hard"} else "medium",
        response_language=_typed_lang(lang),
    )

    if cleaned_question:
        key_err = validate_flash_answer_key(
            answer_mode=resolved_mode, options=cleaned_options, correct_option_index=coerced_index,
            correct_option_indices=coerced_indices, fill_blank_answers=cleaned_blanks, correct_sort_order=cleaned_sort,
        )
        if key_err:
            raise ValueError(key_err)
        subject_info = classify_learning_subject(cleaned_focus, cleaned_skill, str(context or ""), cleaned_question)
        k_type = "engineering_concept" if subject_info.family == "code" else "domain_concept"
        card = TrainingCardCandidateSnapshot(
            card_id=str(uuid4()),
            card_type="flash",
            title=str(title or "").strip() or _localized_text(
                f"Review: {cleaned_focus or 'Concept recall'}",
                f"复习：{cleaned_focus or '概念回忆'}",
                lang,
            ),
            status="candidate",
            learning_phase="try",
            created_from=created_from,
            why_now=str(why_now or "").strip() or _localized_text(
                "Scheduled active recall to consolidate this concept.",
                "通过主动回忆巩固这个概念。",
                lang,
            ),
            focus_area=cleaned_focus,
            target_skill=cleaned_skill,
            knowledge_type=k_type,
            question=cleaned_question,
            context=str(context or "").strip(),
            answer_mode=resolved_mode,
            options=cleaned_options,
            correct_option_index=coerced_index,
            correct_option_indices=coerced_indices,
            fill_blank_answers=cleaned_blanks,
            correct_sort_order=cleaned_sort,
            expected_answer=resolved_expected or _localized_text(
                f"A concise, accurate explanation of {cleaned_focus or 'this concept'}.",
                f"对 {cleaned_focus or '这个概念'} 给出简洁准确的解释。",
                lang,
            ),
            hint_ladder=clean_string_list(hint_ladder) or [
                _localized_text("Recall the core definition or rule first.", "先回忆核心定义或规则。", lang),
                _localized_text("Check one concrete boundary or failure case.", "再结合一个具体边界或反例核对。", lang),
            ],
            common_mistakes=clean_string_list(common_mistakes),
            feedback=feedback if isinstance(feedback, dict) and feedback else {
                "correct": _localized_text("Solid recall — this concept is reinforced.", "回忆准确，这个概念已得到巩固。", lang),
                "incorrect": _localized_text("Review the expected answer and try recalling it once more.", "对照参考要点再巩固一遍，并重新回忆。", lang),
            },
            difficulty=gen_ctx.difficulty,
            project_id=workspace_id,
            source_chain=["coach_review_card"],
        )
        card = _ensure_flash_contract(card, gen_ctx, gen_ctx.source)
    else:
        generator = card_generator or CardGenerationService()
        try:
            card = generator.generate_card(gen_ctx.source, gen_ctx, allow_llm=bool(card_generator))
        except Exception:
            logger.debug("Falling back to deterministic review card generation", exc_info=True)
            card = generator.generate_card(gen_ctx.source, gen_ctx, allow_llm=False, fallback_reason="provider_error")
        if str(title or "").strip():
            card = card.model_copy(update={"title": str(title).strip()})

    active_card = activate_saved_card(memory_service, workspace_id, card, activate=activate)
    due_iso = initialize_card_fsrs_state(memory_service, workspace_id, active_card, due_at=due_at, persist=True)
    return card_response_payload(active_card, due_at=due_iso)


def create_and_activate_practice_card(
    memory_service: Any,
    workspace_id: str,
    *,
    title: str = "",
    problem_statement: str = "",
    deliverable: str = "",
    focus_area: str = "",
    target_skill: str = "",
    scenario: str = "",
    suggested_workspace_action: str = "",
    verification_steps: list[str] | None = None,
    acceptance_criteria: list[str] | None = None,
    files_to_touch: list[str] | None = None,
    expected_symbols: list[str] | None = None,
    hint_ladder: list[str] | None = None,
    self_check: list[str] | None = None,
    why_now: str = "",
    difficulty: str = "medium",
    created_from: TrainingCardCreatedFrom = "conversation",
    response_language: str | None = None,
    card_generator: CardGenerationService | None = None,
    activate: bool = True,
) -> dict[str, Any]:
    """Create, persist, and activate one interactive Practice Card (`practice`)."""
    lang = resolve_workspace_card_language(memory_service, workspace_id, response_language)
    cleaned_focus = str(focus_area or target_skill or title).strip()
    cleaned_skill = str(target_skill or cleaned_focus).strip()
    cleaned_problem = str(problem_statement or "").strip()
    gen_ctx = CardGenerationContext(
        workspace_id=workspace_id,
        source="conversation_gap",
        card_type="practice",
        focus_area=cleaned_focus,
        target_skill=cleaned_skill,
        context_hint=str(scenario or cleaned_problem).strip(),
        why_now=str(why_now or "").strip(),
        difficulty=difficulty if difficulty in {"easy", "medium", "hard"} else "medium",
        response_language=_typed_lang(lang),
    )

    if cleaned_problem:
        cleaned_verify = clean_string_list(verification_steps)
        cleaned_criteria = clean_string_list(acceptance_criteria) or cleaned_verify
        cleaned_deliverable = str(deliverable or "").strip() or _localized_text(
            f"One small verified result demonstrating {cleaned_focus or 'this skill'}.",
            f"产出一个可验证的小结果，证明掌握了 {cleaned_focus or '这项技能'}。",
            lang,
        )
        card = TrainingCardCandidateSnapshot(
            card_id=str(uuid4()),
            card_type="practice",
            title=str(title or "").strip() or _localized_text(
                f"Practice: {cleaned_focus or 'Focused exercise'}",
                f"练习：{cleaned_focus or '聚焦训练'}",
                lang,
            ),
            status="candidate",
            learning_phase="try",
            created_from=created_from,
            why_now=str(why_now or "").strip() or _localized_text(
                "Turn understanding into one concrete verified practice move.",
                "把理解落成一次具体、可验证的练习动作。",
                lang,
            ),
            focus_area=cleaned_focus,
            target_skill=cleaned_skill,
            scenario=str(scenario or "").strip() or _localized_text(
                f"Apply {cleaned_focus or 'this concept'} in one bounded exercise.",
                f"在一个边界清晰的小任务中实践 {cleaned_focus or '这个概念'}。",
                lang,
            ),
            problem_statement=cleaned_problem,
            suggested_workspace_action=str(suggested_workspace_action or "").strip() or cleaned_problem,
            deliverable=cleaned_deliverable,
            learner_deliverables=[cleaned_deliverable],
            verification_steps=cleaned_verify or [
                _localized_text("Verify the output directly against the target behavior.", "对照预期行为直接验证产出结果。", lang)
            ],
            grading_rubric=cleaned_criteria or [cleaned_deliverable],
            acceptance_criteria=cleaned_criteria,
            files_to_touch=clean_string_list(files_to_touch),
            expected_symbols=clean_string_list(expected_symbols),
            hint_ladder=clean_string_list(hint_ladder),
            self_check=clean_string_list(self_check),
            difficulty=gen_ctx.difficulty,
            project_id=workspace_id,
            source_chain=["coach_practice_card"],
        )
        card = _ensure_practice_contract(card, gen_ctx)
    else:
        generator = card_generator or CardGenerationService()
        try:
            card = generator.generate_card("conversation_gap", gen_ctx, allow_llm=bool(card_generator))
        except Exception:
            logger.debug("Falling back to deterministic practice card generation", exc_info=True)
            card = generator.generate_card("conversation_gap", gen_ctx, allow_llm=False, fallback_reason="provider_error")
        if str(title or "").strip():
            card = card.model_copy(update={"title": str(title).strip()})

    active_card = activate_saved_card(memory_service, workspace_id, card, activate=activate)
    return card_response_payload(active_card, due_at=None)


def materialize_review_card_for_concept(
    memory_service: Any,
    workspace_id: str,
    *,
    concept: str,
    focus_area: str = "",
    task_hint: str = "",
    response_language: str | None = None,
    card_generator: CardGenerationService | None = None,
) -> TrainingCardCandidateSnapshot:
    """Reuse an open saved Review Card for `concept` or create & activate a grounded one."""
    target_key = normalize_review_concept_key(concept or focus_area)
    if target_key:
        for existing in memory_service.get_cards(workspace_id):
            if existing.card_type != "flash" or existing.review_state != "saved":
                continue
            if existing.status not in {"candidate", "active", "needs_primer", "blocked", "skipped", "answered"}:
                continue
            candidate_keys = {
                normalize_review_concept_key(existing.focus_area),
                normalize_review_concept_key(existing.target_skill),
                normalize_review_concept_key(existing.title),
            }
            if target_key in candidate_keys:
                reusable = (
                    existing.model_copy(
                        update={
                            "status": "candidate",
                            "learner_answer": "",
                            "learner_selected_option_indices": [],
                            "learner_fill_blank_answers": {},
                            "learner_sort_order": [],
                        }
                    )
                    if existing.status in {"answered", "needs_primer", "skipped", "blocked"}
                    else existing
                )
                return activate_saved_card(memory_service, workspace_id, reusable, activate=True)

    lang = resolve_workspace_card_language(memory_service, workspace_id, response_language)
    display_concept = str(concept or focus_area).strip() or _localized_text("review concept", "待复习概念", lang)
    question = (
        task_hint.strip()
        if task_hint and task_hint.strip()
        else _localized_text(
            f"Explain the core idea, boundary, and one concrete example of {display_concept} from memory.",
            f"不看笔记，从记忆中讲清「{display_concept}」的核心原理、适用边界，并举一个具体例子。",
            lang,
        )
    )
    created = create_and_activate_review_card(
        memory_service,
        workspace_id,
        title=_localized_text(f"Review: {display_concept}", f"复习：{display_concept}", lang),
        question=question if card_generator is None else "",
        focus_area=focus_area or display_concept,
        target_skill=display_concept,
        context=task_hint.strip(),
        why_now=_localized_text(
            f"Scheduled review started for {display_concept}.",
            f"已开始「{display_concept}」的间隔复习卡片。",
            lang,
        ),
        created_from="review_due",
        due_at=utc_now(),
        response_language=lang,
        card_generator=card_generator,
        activate=True,
    )
    card_id = str(created["card_id"])
    activated = memory_service.get_card(workspace_id, card_id)
    assert activated is not None
    return activated
