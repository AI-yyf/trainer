"""CardGenerationService part 4/5: _generate_from_practice_feedback, _generate_from_dependency_mastery, _generate_from_review_due, _generate_stub, generate_card."""

from __future__ import annotations

import json
from typing import Any

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from ....platform.text import localized_text as _localized_text
from .card_generator_card_fields import (
    _make_guided_scenario_pack_card,
    derive_acceptance_criteria,
)
from .card_generator_generate_from_plan import CardGenerationServiceGenerateFromPlan
from .card_generator_parse_llm_json import _has_flash_answer_key, _model_card_from_fields
from .card_templates import CardGenerationProviderFailure as CardGenerationProviderFailure
from .card_templates import (
    _match_guided_scenario_pack,
    _subject_lane,
)

_FLASH_DEFAULT_SOURCES = frozenset({
    "plan_requirement",
    "resource_knowledge",
    "dependency_mastery",
    "review_due",
    "coach_action_flashcard_create",
})


def _normalize_generation_source(source: str) -> str:
    cleaned = str(source or "").strip()
    if cleaned in {"review_queue", "review"}:
        return "review_due"
    return cleaned


def _default_card_type_for_source(source: str, context: CardGenerationContext) -> str:
    explicit = context.card_type if "card_type" in context.model_fields_set else None
    if explicit in {"practice", "flash"}:
        return explicit
    if source in _FLASH_DEFAULT_SOURCES or source in {"review_due", "coach_action_flashcard_create"}:
        return "flash"
    return context.card_type if context.card_type in {"practice", "flash"} else "practice"


class CardGenerationServiceGenerateFromPractice(CardGenerationServiceGenerateFromPlan):

    def _generate_from_practice_feedback(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = context.card_type or "practice"
        if allow_llm and self._has_usable_llm_provider() and (llm_card := self._try_llm_generation(context, "practice_feedback", card_type)) is not None:
            return llm_card
        if card_type == "practice" and (guided_pack := _match_guided_scenario_pack(context, source="practice_feedback")):
            return _make_guided_scenario_pack_card(
                guided_pack, context, "practice", context.response_language or "en-US",
            )
        if card_type == "practice":
            lang = context.response_language
            def _loc(en: str, zh: str) -> str:
                return _localized_text(en, zh, lang)

            skill = context.focus_area or context.target_skill or "this skill"
            is_code = _subject_lane(context) == "code"
            deliverable = (
                _loc("An improved implementation addressing the feedback.", "一个针对反馈完成改进的实现。")
                if is_code
                else _loc("A revised artifact or explanation that addresses the feedback.", "一个已经回应反馈的修订结果或解释。")
            )
            rubric = [
                _loc("Feedback points addressed", "反馈点已处理"),
                _loc("Quality or clarity maintained or improved", "质量或清晰度保持住了，或者更好了"),
            ]
            return TrainingCardCandidateSnapshot(
                card_type="practice",
                title=_loc(f"Practice: Improve {skill}", f"练习：改进 {skill}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                scenario=_loc(context.context_hint or "Address feedback from a recent practice session.", context.context_hint or "根据最近一次练习反馈来改进。"),
                problem_statement=(
                    _loc(f"Based on recent feedback, improve your {skill} implementation.", f"根据最近反馈，改进你的 {skill} 实现。")
                    if is_code
                    else _loc(f"Based on recent feedback, improve your work on {skill}.", f"根据最近反馈，改进你在 {skill} 上的这一步。")
                ),
                suggested_workspace_action=(
                    _loc("Review feedback and refactor your code.", "回看反馈并重构代码。")
                    if is_code
                    else _loc("Review the feedback and revise one small part of the work.", "回看反馈，并只修改这份工作里很小的一处。")
                ),
                api_hints=[_loc("Review the most relevant note, example, or reference for this skill area.", "回看这个技能最相关的一条笔记、例子或参考材料。")],
                deliverable=deliverable,
                self_check=[
                    _loc("Does the revision address the feedback points?", "这次修订有回应反馈点吗？"),
                    _loc("Is the improvement specific and visible?", "这次改进是否足够具体，而且看得见？"),
                ],
                grading_rubric=rubric,
                acceptance_criteria=(
                    derive_acceptance_criteria(deliverable, rubric, context.target_skill or context.focus_area or "", language=lang)
                    if is_code
                    else list(rubric)
                ),
                stuck_recovery=_loc("Re-read the original feedback carefully and implement one fix at a time.", "重新仔细阅读原始反馈，一次只做一个修复。"),
                reflection_prompt=_loc("What did the feedback reveal about your understanding?", "这次反馈暴露了你理解里的什么问题？"),
                difficulty="medium",
            )
        return self._make_fallback_card("practice_feedback", context)

    def _generate_from_dependency_mastery(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = context.card_type or "flash"
        if allow_llm and self._has_usable_llm_provider() and (
            llm_card := self._try_llm_generation(context, "dependency_mastery", card_type)
        ) is not None:
            return llm_card
        if guided_pack := _match_guided_scenario_pack(context, source="dependency_mastery"):
            return _make_guided_scenario_pack_card(
                guided_pack, context, card_type, context.response_language or "en-US",
            )
        if card_type == "flash":
            lang = context.response_language
            def _loc(en: str, zh: str) -> str:
                return _localized_text(en, zh, lang)

            skill = context.target_skill or context.focus_area or "prerequisite skill"
            return TrainingCardCandidateSnapshot(
                card_type="flash",
                title=_loc(f"Flash: Prerequisite {skill}", f"闪记：前置技能 {skill}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                knowledge_type="engineering_concept",
                question=_loc(f"What is {skill} and why is it a prerequisite for your current work?", f"{skill} 是什么，为什么它是你当前工作的前置技能？"),
                context=_loc(context.context_hint or "This prerequisite skill needs mastery before advancing.", context.context_hint or "这个前置技能需要先掌握，才能继续往下推进。"),
                answer_mode="text",
                expected_answer=_loc(f"A clear explanation of {skill} and its role as a foundation.", f"对 {skill} 及其作为基础能力的作用给出清晰解释。"),
                hint_ladder=[
                    _loc(f"Think about what {skill} enables.", f"先想想 {skill} 能让你做什么。"),
                    _loc("Consider how this concept connects to what you're currently learning.", "再考虑它和你现在学习的内容如何连接。"),
                ],
                common_mistakes=[
                    _loc("Confusing this prerequisite with more advanced concepts.", "把这个前置技能和更高级的概念混淆。"),
                    _loc("Skipping fundamentals too quickly.", "太快跳过基础。"),
                ],
                feedback={
                    "correct": _loc("Great! You have the foundation needed to move forward.", "很好，你已经具备继续往前的基础了。"),
                    "incorrect": _loc("Spend more time on this foundation before advancing.", "先把这个基础学稳，再继续往下。"),
                },
                difficulty="easy",
            )
        return self._make_fallback_card("dependency_mastery", context)

    def _generate_from_review_due(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = _default_card_type_for_source("review_due", context)
        if allow_llm and self._has_usable_llm_provider() and (llm_card := self._try_llm_generation(context, "review_due", card_type)) is not None:
            return llm_card
        if card_type == "flash" and (guided_pack := _match_guided_scenario_pack(context, source="review_due")):
            return _make_guided_scenario_pack_card(
                guided_pack, context, "flash", context.response_language or "en-US",
            )
        if card_type == "flash":
            lang = context.response_language
            def _loc(en: str, zh: str) -> str:
                return _localized_text(en, zh, lang)

            skill = context.focus_area or context.target_skill or "review concept"
            return TrainingCardCandidateSnapshot(
                card_type="flash",
                title=_loc(f"Review: {skill}", f"复习：{skill}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                knowledge_type="engineering_concept",
                question=_loc(f"Explain the key aspects of {skill} from memory.", f"请从记忆中说明 {skill} 的关键点。"),
                context=_loc(context.context_hint or "Scheduled review - recall and reinforce this concept.", context.context_hint or "计划中的复习 - 回忆并巩固这个概念。"),
                answer_mode="text",
                expected_answer=_loc(f"A complete explanation of {skill} covering the main points.", f"对 {skill} 的完整说明，覆盖主要要点。"),
                hint_ladder=[
                    _loc("Start with the core definition.", "先从核心定义开始。"),
                    _loc("Think about when and why you would use this.", "想想你会在什么情况下、为什么使用它。"),
                ],
                common_mistakes=[
                    _loc("Forgetting edge cases or limitations.", "遗漏边界情况或限制。"),
                    _loc("Confusing with similar concepts.", "把它和相似概念混淆。"),
                ],
                feedback={
                    "correct": _loc("Your recall is solid - this concept is well-reinforced.", "很好，你的回忆很稳，这个概念已经被巩固。"),
                    "incorrect": _loc("This needs more reinforcement. Review the original material.", "这里还需要更多巩固。请回到原始材料。"),
                },
                difficulty="medium",
            )
        return self._make_fallback_card("review_due", context)

    def _generate_from_coach_flashcard_create(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        raw_hint = str(context.context_hint or "").strip()
        if raw_hint.startswith("{"):
            try:
                parsed = json.loads(raw_hint)
            except (json.JSONDecodeError, ValueError):
                parsed = None
            if isinstance(parsed, dict):
                normalized: dict[str, Any] = {
                    "title": parsed.get("title") or context.focus_area or parsed.get("question") or "",
                    "question": parsed.get("question") or "",
                    "answer_mode": parsed.get("answer_mode") or parsed.get("answerMode") or "text",
                    "options": parsed.get("options") or parsed.get("choices") or [],
                    "expected_answer": parsed.get("expected_answer") or parsed.get("expectedAnswer") or "",
                    "correct_option_index": parsed.get("correct_option_index") if "correct_option_index" in parsed else parsed.get("correctOptionIndex"),
                    "correct_option_indices": parsed.get("correct_option_indices") or parsed.get("correctOptionIndices") or [],
                    "correct_sort_order": parsed.get("correct_sort_order") or parsed.get("correctSortOrder") or [],
                    "fill_blank_answers": parsed.get("fill_blank_answers") or parsed.get("fillBlankAnswers") or {},
                    "hint_ladder": parsed.get("hint_ladder") or parsed.get("hintLadder") or [],
                    "context": parsed.get("context") or "",
                    "focus_area": parsed.get("focus_area") or parsed.get("focusArea") or context.focus_area or "",
                    "target_skill": parsed.get("target_skill") or parsed.get("targetSkill") or context.target_skill or "",
                }
                if str(normalized["question"]).strip() and _has_flash_answer_key(normalized):
                    return _model_card_from_fields(normalized, context, "coach_action_flashcard_create", "flash")
        flash_ctx = context.model_copy(update={"card_type": "flash"})
        try:
            return self._generate_from_conversation_gap(flash_ctx, allow_llm=allow_llm)
        finally:
            if (nested_reason := self._take_llm_failure(flash_ctx, "conversation_gap", "flash")):
                self._remember_llm_failure(context, "coach_action_flashcard_create", "flash", nested_reason)

    def _generate_stub(self, context: CardGenerationContext, *, allow_llm: bool = True) -> TrainingCardCandidateSnapshot:
        return self._make_fallback_card("conversation_gap", context)

    def generate_card(
        self,
        source: str,
        context: CardGenerationContext,
        *,
        allow_llm: bool = True,
        fallback_reason: str | None = None,
    ) -> TrainingCardCandidateSnapshot:
        """Main entry point — prefers LLM generation when a usable provider exists."""
        normalized_source = _normalize_generation_source(source)
        effective_card_type = _default_card_type_for_source(normalized_source, context)
        usable_provider = allow_llm and self._has_usable_llm_provider()
        guided_pack = (
            _match_guided_scenario_pack(
                context,
                source=normalized_source,
                allow_resource_content=usable_provider,
            )
            if (not usable_provider or normalized_source == "resource_knowledge")
            else None
        )
        if guided_pack:
            card = _make_guided_scenario_pack_card(
                guided_pack, context, effective_card_type, context.response_language or "en-US",
            )
            if normalized_source == "plan_requirement" and context.plan_stage_id:
                card.plan_links = [context.plan_stage_id]
        else:
            handler = {
                "conversation_gap": self._generate_from_conversation_gap,
                "coach_action_flashcard_create": self._generate_from_coach_flashcard_create,
                "plan_requirement": self._generate_from_plan_requirement,
                "resource_knowledge": self._generate_from_resource_knowledge,
                "practice_feedback": self._generate_from_practice_feedback,
                "dependency_mastery": self._generate_from_dependency_mastery,
                "review_due": self._generate_from_review_due,
            }.get(normalized_source)
            if handler is None:
                if allow_llm and self._provider is not None:
                    raise CardGenerationProviderFailure("unknown_source", response_language=context.response_language)
                card = self._generate_stub(context, allow_llm=False)
            else:
                card = handler(context, allow_llm=allow_llm)
        pending_fallback_reason = (
            self._take_llm_failure(context, normalized_source, effective_card_type)
            or self._take_llm_failure(context, "conversation_gap", effective_card_type)
        )
        if allow_llm and not guided_pack and pending_fallback_reason and self._provider is not None:
            raise CardGenerationProviderFailure(pending_fallback_reason, response_language=context.response_language)
        return self._finalize_card(
            card, normalized_source, context, fallback_reason=fallback_reason or pending_fallback_reason,
        )
